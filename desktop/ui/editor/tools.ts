namespace EditorCore{
  type ToolProperty='selection'|'wand'|'brush'|'perfect'|'ink'|'alpha'|'transform'|'spray'|'confirm';
  const toolGroups:readonly (readonly [Tool,string,...ToolProperty[]][])[]=[
    [['select','select','selection'],['selectEllipse','selectEllipse','selection'],['lasso','lasso','selection'],['polygonLasso','polygonLasso','selection','confirm'],['wand','wand','selection','wand']],
    [['eyedropper','picker']],[['zoom','zoom']],[['move','move','transform']],
    [['pencil','pencil','brush','perfect','ink','alpha'],['spray','spray','spray','ink','alpha']],
    [['eraser','eraser','brush','alpha']],
    [['fill','fill','alpha'],['gradient','gradient','ink','alpha']],
    [['line','line','brush','ink','alpha'],['curve','curve','brush','ink','alpha','confirm']],
    [['rect','rect','brush','ink','alpha'],['rectFilled','rectFilled','brush','ink','alpha'],['ellipse','ellipse','brush','ink','alpha'],['ellipseFilled','ellipseFilled','brush','ink','alpha']],
    [['contour','contour','ink','alpha'],['polygonFill','polygonFill','ink','alpha','confirm']],
    [['blur','blur','brush','ink','alpha'],['smudge','smudge','brush','ink','alpha'],['jumble','jumble','brush','ink','alpha']],
    [['hand','hand']]
  ];
  export const toolSlots=toolGroups.map((group,slot)=>group.map(([id,icon,...properties],order)=>({id,icon,properties,slot,order,action:`tool.${id}`})));
  export const toolMetadata=Object.fromEntries(toolSlots.flat().map(item=>[item.id,item])) as Record<Tool,(typeof toolSlots)[number][number]>;
  export const isSelectionTool=(tool:Tool)=>toolMetadata[tool].properties.includes('selection');
  export function effectiveTool(tool:Tool,state:{alt?:boolean;altGraph?:boolean;shift?:boolean;pan?:boolean;middle?:boolean;reference?:boolean}):Tool{
    if(state.pan||state.middle)return 'hand';
    if(tool==='zoom'&&!state.reference)return tool;
    return state.alt&&!state.altGraph&&!(state.shift&&isSelectionTool(tool))?'eyedropper':tool;
  }
  export function rasterCurve(start:Point,end:Point,controls:readonly Point[],plot:(x:number,y:number)=>void){
    if(!controls.length){EditorCore.plotLine(start.x,start.y,end.x,end.y,plot);return;}
    const nodes=[start,...controls,end];
    const steps=Math.max(1,Math.ceil(nodes.slice(1).reduce((sum,point,index)=>sum+Math.hypot(point.x-nodes[index].x,point.y-nodes[index].y),0)));
    let previous=start;
    for(let step=1;step<=steps;step++){
      const amount=step/steps,work=nodes.map(point=>({...point}));
      for(let count=work.length-1;count>0;count--)for(let index=0;index<count;index++){
        work[index].x+=(work[index+1].x-work[index].x)*amount;
        work[index].y+=(work[index+1].y-work[index].y)*amount;
      }
      const next={x:Math.round(work[0].x),y:Math.round(work[0].y)};
      EditorCore.plotLine(previous.x,previous.y,next.x,next.y,plot);previous=next;
    }
  }
  export function rasterShape(tool:'line'|'rect'|'ellipse',start:Point,end:Point,filled:boolean,plot:(x:number,y:number)=>void){
    if(tool==='line'){EditorCore.plotLine(start.x,start.y,end.x,end.y,plot);return;}
    const left=Math.min(start.x,end.x),top=Math.min(start.y,end.y),right=Math.max(start.x,end.x),bottom=Math.max(start.y,end.y);
    const radiusX=(right-left+1)/2,radiusY=(bottom-top+1)/2;
    const inside=(x:number,y:number)=>x>=left&&x<=right&&y>=top&&y<=bottom&&
      (tool==='rect'||((x-left+0.5-radiusX)/radiusX)**2+((y-top+0.5-radiusY)/radiusY)**2<=1);
    for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++){
      if(inside(col,row)&&(filled||!inside(col-1,row)||!inside(col+1,row)||!inside(col,row-1)||!inside(col,row+1)))plot(col,row);
    }
  }
  export function gradientAmount(start:Point,end:Point,x:number,y:number){
    const dx=end.x-start.x,dy=end.y-start.y;
    return Math.max(0,Math.min(1,((x-start.x)*dx+(y-start.y)*dy)/(dx*dx+dy*dy||1)));
  }
  export function sampleInk(source:Uint8ClampedArray,width:number,height:number,x:number,y:number,previous:Point|null){
    return sampleInkAt((col,row)=>source.subarray((row*width+col)*4,(row*width+col)*4+4),width,height,x,y,previous);
  }
  export function sampleInkAt(read:(x:number,y:number)=>ArrayLike<number>,width:number,height:number,x:number,y:number,previous:Point|null){
    if(previous)return read(previous.x,previous.y);
    const result=[0,0,0,0];let count=0;
    for(let row=Math.max(0,y-1);row<=Math.min(height-1,y+1);row++)for(let col=Math.max(0,x-1);col<=Math.min(width-1,x+1);col++){
      const pixel=read(col,row);
      for(let channel=0;channel<4;channel++)result[channel]+=pixel[channel];
      count++;
    }
    return result.map(sum=>Math.round(sum/count));
  }
}
